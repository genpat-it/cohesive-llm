# Using Workflow Studio

[Back to setup](../README.md) · [Watch the live walkthrough](demo/README.md) · [Screenshot gallery](screenshots/README.md)

We follow two paired-end *Staphylococcus aureus* sequencing runs through quality control and trimming. The goal is to prepare each sample for subsequent assembly while preserving its accession and R1/R2 pairing. The [example directory](../examples/paired-read-preparation/README.md) contains public read subsets, a sample table and the saved workflow from the demonstration.

[![The expanded preprocessing work in Studio](screenshots/preprocessing/34-full-preprocessing-diagram.png)](screenshots/preprocessing/34-full-preprocessing-diagram.png)

## 1. Start the application

Follow the [setup instructions](../README.md#4-quickstart--local-setup). Connect a model that supports streaming tool calls through an OpenAI-compatible endpoint. The [Qwen4 setup](qwen4.md) describes our local GPU endpoint.

| Installation | URL | Sign in |
| --- | --- | --- |
| Local demo | http://127.0.0.1:5173 | `admin` / `admin` |
| Docker deployment | http://127.0.0.1:8088 | The account created during setup |

Use a local demo account only for the loopback installation.

## 2. Open or import a project

Use **New project** and give the project a name. Select **Import project** to import a ZIP of workflow source and input files. You can also import from an allowed HTTPS Git repository. The file tree in **Code** shows the project contents.

For the read preparation demonstration, download or open the [example files](../examples/paired-read-preparation/README.md). From the repository root, create either an input-only ZIP to start from chat or a ZIP with the saved workflow to try the editor directly.

```sh
cd examples/paired-read-preparation
zip -r paired-reads-input.zip samples.csv read_sources.json reads
zip -r paired-reads-workflow.zip main.nf samples.csv read_sources.json reads
```

The example has 10,000 paired reads from each of ERR044595 and ERR064912, selected from the published [nf-core/bacass test inputs](https://github.com/nf-core/test-datasets/tree/32853ba6db10b45dce00b3986b9be39f9aaab038). The actual read IDs were matched before creating the subsets. The accession metadata and checksums are listed in read_sources.json.

[![The two sample pairs in the saved input table](screenshots/preprocessing/01-input.png)](screenshots/preprocessing/01-input.png)

## 3. Discuss the analysis

Choose **Auto** to ask questions and request changes in one conversation.

| Mode | Purpose |
| --- | --- |
| **Auto** | Choose discussion or workflow tools for the current request. |
| **Discuss (read only)** | Explain the data, source, component requirements or the effect of a proposed change. |
| **Workflow assistant** | Create or edit the workflow and check its saved revisions. |
| **Draft workflow first** | Start a new workflow under the prepared-draft profile. |
| **Legacy assistant** | Use the earlier assistant profile. |

In the recorded session, we asked the assistant to read the local sample table and explain why the two mates must stay together. We then asked why FastQC before and after trimming would be useful.

[![The assistant discusses quality control and trimming before writing the workflow](screenshots/preprocessing/02b-discussion-qc.png)](screenshots/preprocessing/02b-discussion-qc.png)

## 4. Ask the assistant to build the workflow

Continue in the same project and ask for an implementation, for example:

> Build a workflow from samples.csv. Run FastQC on the raw paired reads, trim with fastp, then run FastQC on the trimmed pair. Preserve the sample IDs and both mates, keep the reports, and run it using the local project tools.

Select **Project tools** in the assistant's check setting and ensure the real tools are available. The demonstration uses fastp 0.23.1 and FastQC 0.12.1, with Nextflow 26.04.6 and the legacy DSL2 parser.

The assistant saves the source and can check the first draft. The recorded turn initially encountered execution failures and then revised the workflow. Open **Code** to see saved source, **Changes** to see changes, and **Workflow** to see the diagram. On screens of at least 1360 pixels, choose **Split** to display chat, code and the diagram together. Drag the dividers to adjust each pane.

[![The Code tab with the saved preprocessing source and project files](screenshots/preprocessing/38-code-tab.png)](screenshots/preprocessing/38-code-tab.png)

## 5. Inspect the graph and its connection to the source

Open **Workflow** and use **Overview** or **Diagram**. Expand the SAMPLE QC subworkflow to see the raw-read QC, trimming and post-trimming QC steps. Choose a step to inspect its input, output and setting. Select a connection to follow the data from its producer to its consumer.

[![Expanded quality control and trimming workflow](screenshots/preprocessing/34-full-preprocessing-diagram.png)](screenshots/preprocessing/34-full-preprocessing-diagram.png)

Use **Expand workspace** and select SAMPLE_QC from the subworkflow selector to inspect the full graph. Use **Open source** when an operation has a source location. In Split view, selecting a step can show its source alongside the graph. Use **Locate** when a cursor position in the saved code can be associated with a diagram step.

[![The selected review filter and corresponding saved source in Split view](screenshots/preprocessing/39-split-code-diagram.png)](screenshots/preprocessing/39-split-code-diagram.png)

When captured output records are available, enter a run accession in the sample search box and select **Evidence**. The screenshot below shows the actual records captured on ERR044595. The earlier or unqualified label means the observation cannot establish every current execution dependency.

[![The sample accession and recorded Fastp and FastQC outputs](screenshots/preprocessing/35-full-sample-evidence.png)](screenshots/preprocessing/35-full-sample-evidence.png)

## 6. Ask for a follow-up change

We asked the assistant to keep both samples in the pipeline and add a separate review stream containing the selected sample's trimmed FastQC records. The saved source exposes `params.review_sample`, initially ERR044595.

[![The workflow following a chat request to add a selected-sample review](screenshots/preprocessing/08-chat-edit.png)](screenshots/preprocessing/08-chat-edit.png)

Ask a read-only follow-up if you want to understand the consequence before modifying the saved source.

> If I change review_sample to ERR064912, will the other sample still go through FastQC and fastp?

[![The assistant explains the effect of the current review rule](screenshots/preprocessing/11-discuss-change.png)](screenshots/preprocessing/11-discuss-change.png)

## 7. Make a change through the diagram

Open **Edit draft**, then open **Inputs**. Change the review_sample value from ERR044595 to ERR064912. Select **Review** to see the saved and proposed source. A supported modification can be checked in a temporary project copy and applied to the saved workflow. Choose **Functional check** when you want the draft check to use the real installed tools.

[![Reviewing the one-line sample selection change in the visual editor](screenshots/preprocessing/13-review-draft.png)](screenshots/preprocessing/13-review-draft.png)

Open Code to inspect the resulting source. Select **Undo** to restore the previous parameter when the saved source permits it.

## 8. Run and verify

Open **Checks**. Choose the supported Nextflow version and workflow compatibility for your project.

| Action | Purpose |
| --- | --- |
| **Syntax** | Parse and analyse the saved source. |
| **Preview** | Construct a workflow graph through Nextflow. |
| **Stub run** | Run using source-owned Nextflow test stubs where available. |
| **Run workflow** | Execute the project with its supplied inputs. |
| **Verify current workflow** | Check execution and supported output requirements on the saved revision. |
| **Check draft** | Check a proposed visual edit before applying it. |

Set verification to **Project tools** for the real preprocessing workflow. Read the execution status as well as output findings. If there is insufficient evidence to certify a requirement or reuse a previous receipt, Studio marks that limitation.

[![Execution and verification status after the visual change](screenshots/preprocessing/17-verification.png)](screenshots/preprocessing/17-verification.png)

The recording includes an additional output audit. The first native pass generated the files, but the publication rules copied the fastp reports and trimmed files to both directories. The assistant then corrected the destination patterns. A subsequent **Run workflow** produced the correctly separated files. We requested a named-output observation through Studio’s verification API to inspect actual sample records. That check recorded the outputs while leaving complete requirement coverage unverified.

## 9. Inspect the results

The independently executed workflow and the direct fastp controls agreed on the retained paired reads.

| Sequencing run | Input pairs | Retained pairs | Q30 before | Q30 after | FastQC HTML reports |
| --- | ---: | ---: | ---: | ---: | ---: |
| ERR044595 | 10,000 | 9,763 | 95.73% | 96.58% | 4 |
| ERR064912 | 10,000 | 9,786 | 96.81% | 96.95% | 4 |

The changed review parameter selects a different report stream while the trimming and QC steps still process both samples. A native execution can succeed while the controller leaves requirements unverified. The independent file check confirmed the read pairing, processed sequence content and report publication. A separate instrumented execution of the visual-edit revision observed ERR064912 in the review output while preserving both samples’ trimmed reads.

[![Actual FastQC per-base quality report produced by the workflow](screenshots/preprocessing/32-fastqc-report.png)](screenshots/preprocessing/32-fastqc-report.png)

See [observed results](../examples/paired-read-preparation/observed_results.json) for the actual read counts, Q30 proportions and preservation checks. The [exact conversation requests](../examples/paired-read-preparation/requests.md) allow you to reproduce the workflow from the input-only project.

The full saved workflow, actual screenshots and a live recording are available in the [example](../examples/paired-read-preparation/README.md), [gallery](screenshots/README.md) and [video page](demo/README.md).

The [earlier accession-table example](USAGE-accession-summary.md) remains available for trying metadata grouping and a numeric threshold edit.
