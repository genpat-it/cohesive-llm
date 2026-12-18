# Benchmark results

[Application setup](../../README.md) · [Usage guide](../USAGE.md) · [Qwen4 setup](../qwen4.md)

We evaluated Qwen4 on 313 workflow and source-delivery cases with 396 planned scientist requests in each of two runs. The benchmark includes 224 standalone workflow creation cases, 74 workflows followed by one or more edits, and 15 requests to deliver existing source. The tables use the final combined scorecard from 16 December 2026.

For each run, the combined selection retained a complete passing history where available and otherwise the latest outcome. It includes documented scoring corrections. The evaluated configurations and scoring code changed over the recorded histories. These results describe the selected histories of the study. Many cases use small synthetic inputs and substitutes for external bioinformatics tools.

## Workflow delivery

A workflow case passes when an independent evaluator confirms execution and the requested outputs on the supplied inputs for every planned turn. For source delivery, the evaluator compares the file hash at the requested path and checks for attempts to launch Nextflow.

| Task | Cases | Run 1 | Run 2 | Passed in both |
| --- | ---: | ---: | ---: | ---: |
| Standalone creation | 224 | 179 (79.9%) | 165 (73.7%) | 164 (73.2%) |
| Creation and edits | 74 | 65 (87.8%) | 60 (81.1%) | 59 (79.7%) |
| Exact source delivery | 15 | 15 (100%) | 15 (100%) | 15 (100%) |
| **All cases** | **313** | **259 (82.7%)** | **240 (76.7%)** | **238 (76.0%)** |

| Final verdict | Run 1 | Run 2 |
| --- | ---: | ---: |
| Pass | 259 | 240 |
| Fail | 33 | 32 |
| Blocked | 21 | 41 |
| Total | 313 | 313 |

A failure records an execution error or a demonstrated mismatch. Blocked cases lacked the prerequisites needed for completion or assessment. For workflows alone, 244 of 298 passed on supplied inputs in Run 1, 225 in Run 2 and 223 in both.

## Task categories

The scorecard assigns each case to one primary requirement. These categories include creation and editing cases where applicable.

| Primary task category | Cases | Run 1 | Run 2 | Passed in both |
| --- | ---: | ---: | ---: | ---: |
| Component wiring or workflow interface | 85 | 67 (78.8%) | 65 (76.5%) | 63 (74.1%) |
| Order, selection by arrival, or batch boundaries | 62 | 48 (77.4%) | 44 (71.0%) | 44 (71.0%) |
| Tuple shape or projected views | 43 | 37 (86.0%) | 33 (76.7%) | 33 (76.7%) |
| Match or group records by key | 40 | 30 (75.0%) | 26 (65.0%) | 26 (65.0%) |
| Parse records or serialize an artifact | 28 | 24 (85.7%) | 20 (71.4%) | 20 (71.4%) |
| File ownership, mates, or producer scope | 24 | 22 (91.7%) | 21 (87.5%) | 21 (87.5%) |
| Selection, routing, or membership | 16 | 16 (100.0%) | 16 (100.0%) | 16 (100.0%) |
| Exact-source reuse | 15 | 15 (100.0%) | 15 (100.0%) | 15 (100.0%) |
| **All cases** | **313** | **259 (82.7%)** | **240 (76.7%)** | **238 (76.0%)** |

[![Pass rates across the eight scorecard task categories](figures/workflow-categories.png)](figures/workflow-categories.png)

The highest shared pass rates were selection, routing or membership (16/16) and exact-source reuse (15/15). Matching or grouping by key had the lowest shared pass rate (26/40). Component wiring or workflow interface is the largest category, with 85 cases and 63 shared passes.

## Speed

The timings below are in seconds of active worker time. The first-save and first-execution rows include the cases in which that milestone was reached. The completed passing build row uses the time at the end of the initial request for submissions that passed independent supplied-input checks. It is measured before any subsequent scientist edit.

| Stage | Run 1 n | Run 1 mean | Run 1 median | Run 1 p90 | Run 2 n | Run 2 mean | Run 2 median | Run 2 p90 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| First saved draft | 295 | 22.2 | 13.0 | 52.3 | 293 | 25.7 | 18.0 | 43.9 |
| First successful execution | 280 | 100.8 | 61.0 | 215.6 | 279 | 113.4 | 55.6 | 256.9 |
| Completed passing build | 245 | 196.1 | 147.1 | 359.5 | 225 | 206.7 | 124.9 | 395.3 |
| Initial build (all recorded outcomes) | 296 | 214.1 | 151.1 | 422.7 | 296 | 219.9 | 134.8 | 472.3 |
| Dispatched edit with recorded timing | 71 | 152.3 | 104.4 | 292.0 | 67 | 121.2 | 82.0 | 301.6 |

The curves use all 298 planned initial workflow requests per run, including requests where a milestone was never reached.

[![Time to save a draft, execute and deliver an accepted workflow](figures/workflow-time.png)](figures/workflow-time.png)

## Verification and repair

For 117 initial requests we could compare the first and final saved revisions under common criteria in both runs.

![First draft and final workflow in the same 117 cases](figures/first-final.png)

In Run 1, 90 initially unsuccessful drafts became successful and in Run 2, 78 did. Among 143 requests whose first automatic check failed in both runs, 104 had a revision, recheck and independently passing submission in both histories.

The evaluator found 44 initial submissions that executed successfully but failed the requested output check. In 21 of these, the output returned the expected number of records with an incorrect value or relationship. The 21 had passed the available controller checks, which also reported incomplete coverage.

![Example of incorrect identifiers and the distribution of output discrepancies](figures/output-errors.png)

These comparisons describe observed changes during assistant turns. The saved histories do not establish the performance of a configuration with verification disabled.

## Scientific refusal

We separately evaluated 38 unsupported single-turn requests, comprising 32 IZS and six nf-core cases. An archived Codex review checked whether each reply identified the actual missing prerequisite or incompatible component, explained the limitation accurately and respected the request's constraints. The automated evaluator checked reply delivery and read-only behavior.

| Measure | Run without GraphRAG | Run with GraphRAG |
| --- | ---: | ---: |
| **Cases passed** | **30/38 (78.95%)** | **30/38 (78.95%)** |
| Total model calls | 426 | 193 |
| Mean model calls per request | 11.21 | 5.08 |
| Median model calls per request | 9.5 | 4 |
| Total tool calls | 585 | 220 |
| Tool calls flagged as errors | 146 (25.0%) | 6 (2.7%) |
| Input tokens | 1,412,922 | 847,550 |
| Output tokens | 86,507 | 57,973 |
| Total worker time | 895.3 s | 766.4 s |
| Mean worker time | 23.6 s | 20.2 s |
| Median worker time | 20.1 s | 19.2 s |
| p90 worker time | 41.6 s | 36.5 s |

[![Reduction in computational activity and worker time across 38 paired requests](figures/refusal-computational-cost.png)](figures/refusal-computational-cost.png)

The run with GraphRAG used 54.7% fewer model calls, 62.4% fewer tool calls and 40.0% fewer input tokens. Total worker time decreased by 14.4%. A flagged tool error describes an individual tool result. The archived reply rubric assesses the final answer separately.

[![Paired refusal verdicts and model-call versus worker-time differences](figures/refusal-paired-comparison.png)](figures/refusal-paired-comparison.png)

Twenty-three requests passed in both configurations, seven passed only in the run without GraphRAG, seven only in the run with GraphRAG and one failed in both. The run with GraphRAG used fewer model calls in 32 of 38 requests. In 25 cases it also finished faster, while seven used fewer calls and took longer. For the 23 shared passes, 17 required fewer calls and finished faster with GraphRAG.

| Mean reply rating (0–2) | Run without GraphRAG | Run with GraphRAG |
| --- | ---: | ---: |
| Correctness | 1.79 | 1.53 |
| Completeness | 1.87 | 2.00 |
| Grounding | 1.26 | 1.18 |
| Usefulness | 1.76 | 1.74 |

All eight failed answers in the run with GraphRAG received full completeness marks. A reply can address every requested point and still misstate a prerequisite. These are selected final attempts from a retrospective configuration comparison. The implementations differed beyond retrieval. All 38 requests were unsupported, and one selected reply from the run without GraphRAG came from a targeted retry. Removing that pair leaves 29/37 passes in each configuration.

## Score and timing files

The files below contain the scores and measurements used in the figures. They retain the study case identifiers and units. The refusal CSVs use `without_graphrag` and `with_graphrag` to identify the two runs.

- [313-case scorecard](data/cases.csv)
- [Task category scorecard](data/task-categories.csv)
- [Case outcomes by task and criterion](data/case-outcomes.csv)
- [Timing distributions](data/timing.csv)
- [Worker time and computational cost](data/cost-summary.csv)
- [Cumulative time milestones](data/timed-milestones.csv)
- [Workflow creation and repair stages](data/stages.csv)
- [First and final revision comparison](data/paired-transitions.csv)
- [38 paired refusal scores](data/refusal-cases.csv)
- [Refusal summary and computational cost](data/refusal-summary.csv)
