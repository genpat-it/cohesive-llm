# Using Workflow Studio

[Application setup](../README.md) · [Watch the live walkthrough (3:28)](demo/README.md) · [Screenshot gallery](screenshots/README.md)

In this walkthrough, we prepare paired-end Illumina reads from two public *Staphylococcus aureus* sequencing runs, ERR044595 and ERR064912. We discuss the analysis, build a Nextflow workflow, change how a sample is selected for review, and inspect the files produced by fastp and FastQC. Follow the steps in the same order as the video.

## 1. Start Studio and sign in

Follow the [installation and model setup](../README.md#4-quickstart--local-setup). Once the dependencies and `.env` are ready, start the local demo from the repository root.

```sh
npm run dev:demo
```

In a second terminal, start the frontend.

```sh
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173).

| Local demo login | Value |
| --- | --- |
| Username | `admin` |
| Password | `admin` |

Click **Sign in**. The demo saves projects in `.runtime/demo`. For a hosted Docker installation, open [http://127.0.0.1:8088](http://127.0.0.1:8088) and use the account created during [deployment](../README.md#step-3--start-with-docker).

[![Studio sign-in screen](screenshots/current/01-sign-in.png)](screenshots/current/01-sign-in.png)

For this example, the worker needs `fastp` and `fastqc` on its executable path. The recording uses fastp 0.23.1, FastQC 0.12.1 and Nextflow 26.04.6. A compatible OpenAI Chat Completions model endpoint is required for the conversation. We use [Qwen4](qwen4.md).

## 2. Create and import a project (0:00)

1. Click **New project** and name it `Paired-end read preparation`.
2. Prepare a ZIP containing the input files. From the repository root, run:

   ```sh
   cd examples/paired-read-preparation
   zip -r paired-reads-input.zip samples.csv read_sources.json reads
   ```

3. Click **Import project**, select `paired-reads-input.zip` and open `samples.csv` in **Code**.
4. Open **Checks**, select Nextflow `26.04.6` and **Legacy DSL2 libraries** under Workflow compatibility. Choose **Auto** and **Project tools** in the assistant settings so coding requests use the real installed tools.

Each row in the table identifies a sequencing run and its matched R1 and R2 files. The [example directory](../examples/paired-read-preparation/README.md) contains 10,000 matched read pairs per run from the public [nf-core/bacass test data](https://github.com/nf-core/test-datasets/tree/32853ba6db10b45dce00b3986b9be39f9aaab038). The original associations and file checksums are in `read_sources.json`.

[![The two input sample pairs saved in Studio](screenshots/preprocessing/01-input.png)](screenshots/preprocessing/01-input.png)

To start with the completed source, create `paired-reads-workflow.zip` using `zip -r paired-reads-workflow.zip main.nf samples.csv read_sources.json reads` from the same directory. Studio also supports importing your own Nextflow project from a ZIP or an allowed HTTPS Git repository.

## 3. Discuss the analysis (0:09–0:28)

In **Auto**, ask about the supplied data before requesting a workflow.

> Read the local samples.csv and read_sources.json in this project. I have paired-end Illumina reads from two public Staphylococcus aureus runs. How should I prepare these reads before assembly, and why should both mates stay linked to their sample? Give a concise answer using the two actual run IDs. Please only discuss; do not edit or execute files.

Then ask:

> Should we compare the read quality before and after trimming? Why use FastQC and fastp for these paired reads? Explain briefly, read only.

[![Read-only discussion of FastQC and fastp](screenshots/preprocessing/02b-discussion-qc.png)](screenshots/preprocessing/02b-discussion-qc.png)

Auto selects discussion or workflow tools for each message. You can also explicitly select **Discuss (read only)** when you want an explanation, or **Workflow assistant** when you want to implement a change.

## 4. Build the preprocessing workflow (0:40)

Continue in the same conversation and ask the assistant to implement the analysis.

> Build a Nextflow workflow using samples.csv. For each sample run FastQC on the raw paired reads, trim with fastp, then run FastQC on the trimmed pair. Preserve each sample accession and R1/R2 pairing. Save paired trimmed FASTQ, raw and trimmed FastQC HTML and ZIP, and fastp JSON and HTML in separate sample-specific output directories. Use a reusable named subworkflow, with named outputs trimmed_pairs, raw_qc, trimmed_qc and fastp_reports carrying the sample accession and actual files. Make trimmed_pairs one record per sample with R1 then R2. Run the real locally installed fastp and FastQC, without containers or stubs. Use at most two threads, paired adapter detection and disable fastp duplication estimation to limit memory. Verify the saved workflow using the supplied reads.

The assistant saves `main.nf` and can check and revise it during the turn. The first automatic checks in our recording failed, and the assistant corrected the workflow. Open **Code** to see the file, **Changes** to inspect source differences, or **Workflow** to see the connections. On screens of at least 1360 pixels, **Split** displays the conversation, code and diagram together.

[![The saved preprocessing workflow after the assistant's repair](screenshots/preprocessing/03-generated-workflow.png)](screenshots/preprocessing/03-generated-workflow.png)

## 5. Add a review output and ask a follow-up (1:11–1:30)

Ask for a separate list of the trimmed FastQC reports for the selected sample, while retaining the complete processing for both samples.

> Keep all current sample processing, raw and trimmed quality reports, fastp reports and trimmed pairs exactly as they are. Add a separate review output from the trimmed FastQC records for just one selected sample, keeping the sample accession and actual report files. Add a scalar default in main.nf named params.review_sample with value ERR044595 so I can switch it in Studio. Expose that result as a named output review_qc, while continuing to process both samples. Verify the updated saved workflow using real tools.

[![The workflow with the added selected-sample review](screenshots/preprocessing/09-edited-workflow.png)](screenshots/preprocessing/09-edited-workflow.png)

Once the workflow is saved, ask what changing the parameter would do.

> If I change review_sample to ERR064912 using the saved code, what changes in the review output, and do both samples still pass through FastQC and fastp? Explain the current source only. Do not edit or execute files.

[![Discussion of the effect of changing the review sample](screenshots/preprocessing/11-discuss-change.png)](screenshots/preprocessing/11-discuss-change.png)

## 6. Edit the workflow visually (1:46–2:04)

1. Open **Workflow**, choose **Edit draft**, then open **Inputs** in the inspector.
2. Change `review_sample` from `ERR044595` to `ERR064912` and click **Review**.
3. Compare **Saved source** with **Proposed source**. Only this parameter should change.
4. Select **Functional check** and click **Check draft** to execute the proposed revision on a temporary project copy. Review the check findings, then click **Apply**.

[![Reviewing the proposed one-line edit before applying it](screenshots/preprocessing/13-review-draft.png)](screenshots/preprocessing/13-review-draft.png)

[![Native draft-check status and available output observations](screenshots/preprocessing/14-draft-checked.png)](screenshots/preprocessing/14-draft-checked.png)

Open **Code** to see the new parameter in the saved file. Select **Verify saved workflow** from Workflow to check the applied revision. Both samples should still pass through the preprocessing steps, but the review output now selects ERR064912. Use **Undo** to restore ERR044595.

[![The restored source after undo](screenshots/preprocessing/20-restored-source.png)](screenshots/preprocessing/20-restored-source.png)

## 7. Check the publication directories (2:16)

The first successful run copied the trimmed files and fastp reports into both publication directories. In the recording, we inspected the files independently and asked for a correction limited to the publication rules.

> I checked the actual outputs from the saved workflow independently. The FASTP publishDir rules copied both the FASTQ files and the fastp JSON/HTML reports into both directories. Please fix only those publication rules: trimmed should contain only the paired FASTQ files; fastp should contain only the fastp JSON and HTML reports. Preserve all processing, both sample IDs, the existing FastQC publication and the review_sample value ERR044595. The workflow should emit trimmed_pairs with at least 2 records. Emit review_qc with at least 1 record. Run real verification and capture the actual named output records so I can inspect them in Studio.

The assistant saved the corrected publication rules. This illustrates why we inspect the delivered files after successful execution.

## 8. Inspect the completed workflow (2:38)

Open **Workflow** and use **Overview** or **Diagram**. Expand `SAMPLE_QC` or select it from the subworkflow selector. Follow the sample input to raw FastQC, fastp, trimmed FastQC and the named outputs. Select a step to inspect its ports and settings, or select an arrow to see how its producer connects to the consumer.

[![Expanded quality control and trimming workflow](screenshots/preprocessing/34-full-preprocessing-diagram.png)](screenshots/preprocessing/34-full-preprocessing-diagram.png)

Open **Split** to select a step and see its corresponding source line beside the diagram. In the screenshot below, the selected filter highlights line 107, which sends the chosen sample's trimmed FastQC reports to `review_qc`. Click a workflow call in the code and use **Locate** to find its step. Drag the pane dividers to resize the views. Use **Code** to browse the full file tree and save any source edits.

[![Workflow filter with its source line and conversation visible in Split view](screenshots/preprocessing/39-split-code-diagram.png)](screenshots/preprocessing/39-split-code-diagram.png)

[![Code tab with the saved source and project files](screenshots/preprocessing/38-code-tab.png)](screenshots/preprocessing/38-code-tab.png)

## 9. Run and verify the saved workflow (2:47)

In **Checks**, select **Run workflow** to execute the saved project using its supplied inputs. In **Workflow**, choose **Verify saved workflow** to check execution and supported output requirements and capture named output records when available. Review the native status and the reported findings in **Checks**.

[![The execution status after running the project](screenshots/preprocessing/27-run-result.png)](screenshots/preprocessing/27-run-result.png)

[![The verification result with named-output observations](screenshots/preprocessing/28-verification.png)](screenshots/preprocessing/28-verification.png)

| Action | Purpose |
| --- | --- |
| Syntax | Parse and analyse the saved source. |
| Preview | Construct a workflow graph through Nextflow. |
| Stub run | Run using source-owned Nextflow test stubs, where available. |
| Run workflow | Execute the project with its supplied inputs. |
| Verify current workflow / Verify saved workflow | Check the saved revision and supported output requirements. |
| Check draft | Check a proposed visual edit before applying it. |

Choose **Project tools** for this example. The original recording requested named-output observation through Studio's verification API. The current **Verify saved workflow** button in the Workflow view requests those observations directly. The recorded native executions passed, while complete scientific requirement coverage remained unverified.

## 10. Follow a sample and open its reports (3:08–3:18)

Return to the expanded `SAMPLE_QC` diagram. Enter `ERR044595` in the sample search box and select **Evidence**. Inspect the captured records for `trimmed_pairs`, `raw_qc`, `trimmed_qc`, `fastp_reports` and `review_qc`. Repeat for `ERR064912`. Both accessions have their processed files, while only ERR044595 appears in the restored review stream. If an observation is labelled earlier or unqualified, check its source revision and available evidence.

[![The selected accession and its recorded preprocessing outputs](screenshots/preprocessing/35-full-sample-evidence.png)](screenshots/preprocessing/35-full-sample-evidence.png)

Open the published fastp JSON/HTML and FastQC HTML reports in the project's `results/<accession>/` directory. You can export the project to open the reports locally.

[![The actual fastp summary produced for a sample](screenshots/preprocessing/30-fastp-report.png)](screenshots/preprocessing/30-fastp-report.png)

[![The actual FastQC report after trimming](screenshots/preprocessing/32-fastqc-report.png)](screenshots/preprocessing/32-fastqc-report.png)

The independently executed workflow and the direct fastp controls agreed on the retained paired reads.

| Sequencing run | Input pairs | Retained pairs | Q30 before | Q30 after | FastQC HTML reports |
| --- | ---: | ---: | ---: | ---: | ---: |
| ERR044595 | 10,000 | 9,763 | 95.73% | 96.58% | 4 |
| ERR064912 | 10,000 | 9,786 | 96.81% | 96.95% | 4 |

The independent checks confirmed matched read pairs, processed sequence content and report publication. A separate instrumented execution after the visual edit observed ERR064912 in the review output and retained both samples' trimmed reads.

[Example input and source](../examples/paired-read-preparation/README.md) · [Exact conversation requests](../examples/paired-read-preparation/requests.md) · [Observed results](../examples/paired-read-preparation/observed_results.json) · [Full video](demo/README.md) · [Earlier metadata grouping example](USAGE-accession-summary.md)
