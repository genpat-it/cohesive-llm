# Studio screenshots

[Usage guide](../USAGE.md) · [Video walkthrough](../demo/README.md) · [Example files](../../examples/accession-summary/README.md)

Start with the paired-end read preprocessing screenshots from the actual live session. The earlier accession example is preserved below for reference. Open any image for the full-size view. The example uses publicly available accession metadata from [GSE37211](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE37211).

The first few historical images are cropped to remove other projects from the sidebar. The reopened PNGs are exported at half the original capture resolution to reduce the download size. They show the restored threshold of two, including a preview of a new unapplied change. The original session shows the edit, verification and undo. The historical screens precede the split workspace update.

## Paired-end read preprocessing (current walkthrough)

The new walkthrough uses the real Studio application, Qwen4, public paired-read subsets and native fastp and FastQC. All full screens below were captured during the live project session or subsequent inspection of its saved source and results. The two detail crops retain the original screenshot pixels.

[![The completed preprocessing workflow with sample evidence](preprocessing/35-full-sample-evidence.png)](preprocessing/35-full-sample-evidence.png)

[Watch the live recording](../demo/README.md) · [Open the example](../../examples/paired-read-preparation/README.md)

| Screen | View |
| --- | --- |
| 1 | [Input sample table with both sequencing accessions](preprocessing/01-input.png) |
| 2 | [Read-only discussion of paired-read identity](preprocessing/02-discussion.png) |
| 3 | [Discussion of raw and post-trimming QC](preprocessing/02b-discussion-qc.png) |
| 4 | [Saved code and workflow after the repair](preprocessing/03-generated-workflow.png) |
| 5 | [Top-level workflow](preprocessing/04-workflow-overview.png) |
| 6 | [Initial workflow view](preprocessing/05-expanded-workflow.png) |
| 7 | [Split source and diagram views](preprocessing/07-code-and-graph.png) |
| 8 | [Review output added through chat](preprocessing/08-chat-edit.png) |
| 9 | [Workflow with review output](preprocessing/09-edited-workflow.png) |
| 10 | [Question about changing the review parameter](preprocessing/11-discuss-change.png) |
| 11 | [Editable project settings](preprocessing/12-inputs-and-settings.png) |
| 12 | [Review of the suggested source change](preprocessing/13-review-draft.png) |
| 13 | [Draft check result](preprocessing/14-draft-checked.png) |
| 14 | [Applied diagram edit](preprocessing/15-applied.png) |
| 15 | [Source after the visual parameter change](preprocessing/16-saved-source.png) |
| 16 | [Native check after applying the edit](preprocessing/17-verification.png) |
| 17 | [Restored parameter after undo](preprocessing/19-undo.png) |
| 18 | [Restored source](preprocessing/20-restored-source.png) |
| 19 | [Expanded final sample preprocessing](preprocessing/21-expanded-workflow.png) |
| 20 | [Expanded graph with transformation steps](preprocessing/22-expanded-projections.png) |
| 21 | [Selected trimming path](preprocessing/23-trimming-inspector.png) |
| 22 | [Focused trimming selection](preprocessing/24-fit-step.png) |
| 23 | [Diagram and source editor](preprocessing/25-source-navigation.png) |
| 24 | [Captured records for ERR044595](preprocessing/26-sample-evidence.png) |
| 25 | [Native Run workflow result](preprocessing/27-run-result.png) |
| 26 | [Functional verification with named output observation](preprocessing/28-verification.png) |
| 27 | [Captured records for ERR064912](preprocessing/29-other-sample.png) |
| 28 | [Actual published fastp report](preprocessing/30-fastp-report.png) |
| 29 | [Fastp filtering and adapter details](preprocessing/31-fastp-report-detail.png) |
| 30 | [Actual trimmed-read FastQC report](preprocessing/32-fastqc-report.png) |
| 31 | [FastQC report quality view](preprocessing/33-fastqc-quality.png) |
| 32 | [Full-screen SAMPLE QC subworkflow](preprocessing/34-full-preprocessing-diagram.png) |
| 33 | [Full-screen workflow with observed sample records](preprocessing/35-full-sample-evidence.png) |
| 34 | [Review filter and its source connection](preprocessing/36-filter-inspector.png) |
| 35 | [Second sample in the output evidence](preprocessing/37-full-other-sample.png) |
| 36 | [Detail crop of the actual fastp summary](preprocessing/fastp-summary-detail.png) |
| 37 | [Detail crop of the complete subworkflow](preprocessing/graph-detail.png) |
| 38 | [Code tab with saved source and project files](preprocessing/38-code-tab.png) |
| 39 | [Split view with the selected workflow filter and source line](preprocessing/39-split-code-diagram.png) |

## Earlier accession-table demonstration

The remaining screenshots show the earlier metadata-grouping example. The current guide uses the paired-end preprocessing workflow.

## Reopened accession example (historical)

These screenshots show the earlier accession project reopened with the Split workspace. The archived conversation and earlier named-output observations are displayed as recorded; we also repeated the visual parameter edit, undo and native verification on the copied project. No new model response was generated. The fresh native execution passed, with incomplete dependency and requirement coverage shown in Checks.

[![Split view and source navigation](current/14-code-to-diagram.png)](current/14-code-to-diagram.png)

| Screen | View |
| --- | --- |
| 1 | [Sign-in page](current/01-sign-in.png) |
| 2 | [Conversation and sample table](current/02-discussion-table.png) |
| 3 | [Split workspace](current/03-split-workspace.png) |
| 4 | [Expanded workflow and both report branches](current/04-expanded-workflow.png) |
| 5 | [Grouping operator and source information](current/05-grouping-operator.png) |
| 6 | [Diagram selection and source editor](current/06-diagram-to-code.png) |
| 7 | [Connection inspector](current/07-connection.png) |
| 8 | [Searching the recorded sample](current/08-sample-evidence.png) |
| 9 | [Analysis overview](current/09-overview.png) |
| 10 | [Workflow inputs and settings](current/10-inputs.png) |
| 11 | [Reviewing a proposed visual edit](current/11-review-draft.png) |
| 12 | [Verification controls and earlier evidence](current/12-checks.png) |
| 13 | [Implementation request, source and workflow](current/13-build-request-code.png) |
| 14 | [Locate the grouping operator from saved code](current/14-code-to-diagram.png) |
| 15 | [Expanded workflow with recorded sample evidence](current/15-expanded-sample-evidence.png) |
| 16 | [Question about a proposed change](current/16-discuss-change.png) |
| 17 | [Saved source after applying the edit](current/17-applied-source.png) |
| 18 | [Restored parameter after undo](current/20-undo.png) |
| 19 | [Native pass and stale receipt with incomplete coverage](current/21-fresh-verification.png) |
| 20 | [Checks after the fresh execution](current/22-verify-controls.png) |
| 21 | [Restored source](current/23-restored-source.png) |

## Original session (historical)

| Screen | View |
| --- | --- |
| 1 | [Project with the input table](session/00-project.jpg) |
| 2 | [First question and reply](session/01-discussion.jpg) |
| 3 | [Local project input and discussion](session/02-local.jpg) |
| 4 | [Answer about sample and run IDs](session/02-answer.jpg) |
| 5 | [Discussion of the proposed report](session/03-proposal.jpg) |
| 6 | [Workflow request submitted](session/04-start.jpg) |
| 7 | [Early saved workflow](session/04-code.jpg) |
| 8 | [Saved Nextflow source](session/04-editor.jpg) |
| 9 | [Expanded subworkflow](session/04-expanded.jpg) |
| 10 | [First working report](session/04-working.jpg) |
| 11 | [Source of first working report](session/04-working-code.jpg) |
| 12 | [Expanded working report](session/04-working-expanded.jpg) |
| 13 | [Grouping operation](session/04-group.jpg) |
| 14 | [Selected output connection](session/04-edge.jpg) |
| 15 | [Assistant stopped with a saved draft](session/04-stopped.jpg) |
| 16 | [Source of the grouping logic](session/05-source.jpg) |
| 17 | [Follow-up about a sample](session/05-sample.jpg) |
| 18 | [Request for a separate review list](session/06-change.jpg) |
| 19 | [Source navigation for the revised workflow](session/06-source.jpg) |
| 20 | [Inputs and settings](session/06-settings.jpg) |
| 21 | [Two report branches](session/06-review.jpg) |
| 22 | [Filter operation](session/06-rule.jpg) |
| 23 | [Saved edit and assistant status](session/06-end.jpg) |
| 24 | [Discussion of the proposed threshold change](session/07-prediction.jpg) |
| 25 | [Verification controls](session/07-verification.jpg) |
| 26 | [Input and setting information](session/07-input.jpg) |
| 27 | [Recorded result](session/07-result.jpg) |
| 28 | [Sample search](session/07-query.jpg) |
| 29 | [Selected sample evidence](session/07-sample.jpg) |
| 30 | [Changing the draft setting](session/08-setting.jpg) |
| 31 | [Saved and proposed source](session/08-diff.jpg) |
| 32 | [Draft check](session/08-check.jpg) |
| 33 | [Checked draft](session/08-tested.jpg) |
| 34 | [Applied draft](session/08-applied.jpg) |
| 35 | [Saved source after applying](session/08-applied-source.jpg) |
| 36 | [Saved workflow checks](session/09-checks.jpg) |
| 37 | [Recorded output view](session/09-result.jpg) |
| 38 | [Single-run sample in the review list](session/09-one-run.jpg) |
| 39 | [Report output details](session/09-delivery.jpg) |
| 40 | [Undo action](session/10-undo.jpg) |
| 41 | [Verification after undo](session/10-check.jpg) |
| 42 | [Restored records view](session/10-restored.jpg) |
| 43 | [Selected sample after undo](session/10-selected.jpg) |
| 44 | [Expanded filter after undo](session/10-diagram.jpg) |

## Reopened project and inspector

[![Expanded workflow with sample evidence](inspector/15-whole-records.png)](inspector/15-whole-records.png)

| Screen | View |
| --- | --- |
| 1 | [Discussion and accession table](inspector/01-table.png) |
| 2 | [Conversation and saved code](inspector/02-code.png) |
| 3 | [Workflow overview](inspector/03-workflow.png) |
| 4 | [Grouping operator](inspector/03a-group.png) |
| 5 | [Filter operator](inspector/04-filter.png) |
| 6 | [Sample evidence](inspector/05-sample.png) |
| 7 | [Expanded subworkflow](inspector/06-expanded.png) |
| 8 | [Connection inspector](inspector/07-edge.png) |
| 9 | [Analysis overview](inspector/08-overview.png) |
| 10 | [Input and threshold setting](inspector/09-input.png) |
| 11 | [Preview of source change](inspector/10-preview.png) |
| 12 | [Connection with its producer and consumer](inspector/11-connection.png) |
| 13 | [Expanded filter rule](inspector/12-rule.png) |
| 14 | [Recorded sample at the filter](inspector/13-record.png) |
| 15 | [Full expanded workflow](inspector/14-whole.png) |
| 16 | [Full workflow with selected sample records](inspector/15-whole-records.png) |
| 17 | [Filter with both output paths](inspector/16-two-paths.png) |
