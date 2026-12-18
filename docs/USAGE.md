# Using Workflow Studio

[Back to setup](../README.md) · [All screenshots](screenshots/README.md) · [Video walkthrough](demo/README.md)

This guide follows one project from a question about sequencing metadata to a working Nextflow report. We use 27 sequencing runs associated with 23 sample accessions from the published RNA-seq study [GSE37211](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE37211). Four samples have two associated runs each. The goal is to create one record per sample while retaining every run identifier.

[![Expanded workflow and the selected sample in Studio](screenshots/current/04-expanded-workflow.png)](screenshots/current/04-expanded-workflow.png)

The main screenshots show current Studio screens captured by reopening the saved project. The conversation and sample observations come from the original session. Split view is shown from the current development build; on builds without Split, use the separate Workflow and Code tabs.

## 1. Start Studio

Follow the [installation instructions](../README.md#4-quickstart--local-setup) to start the API and frontend. Configure your model endpoint through the environment file before starting the worker.

| Installation | URL | Sign in |
| --- | --- | --- |
| Local demo | http://127.0.0.1:5173 | `admin` / `admin` |
| Docker deployment | http://127.0.0.1:8088 | The account created during setup |

The demo account is intended for the local demo. The [Qwen4 setup](qwen4.md) explains how we serve the model on our GPU. Other models can be connected through a compatible Chat Completions endpoint with streaming tool calls.

[![The Studio sign-in page](screenshots/current/01-sign-in.png)](screenshots/current/01-sign-in.png)

## 2. Open or import a project

Use **New project** in the project sidebar and give the project a name. Inside the project, use **Import project** to open a ZIP containing Nextflow source and inputs. Import also accepts HTTPS Git repositories from configured hosts. Open a file in **Code** to inspect its contents. Use **Export project** to download the project files.

For this walkthrough, [the example directory](../examples/accession-summary/README.md) contains the original accession table and saved workflow. From the repository root, create either an input-only ZIP for building the workflow through chat or a ZIP with the saved source for trying the editor directly.

```sh
zip -j accessions-input.zip examples/accession-summary/accessions.csv
zip -j accessions-workflow.zip examples/accession-summary/main.nf examples/accession-summary/accessions.csv
```

Import the first ZIP to follow Sections 3 and 4. If the project already contains files, the import control is beside the file list in Code. Import the second to begin at Section 5 without asking the model to generate the code.

[![The input table in the editor and an empty workflow](screenshots/current/02-discussion-table.png)](screenshots/current/02-discussion-table.png)

## 3. Discuss the analysis

Select **Auto** in the message composer. Studio chooses the discussion or workflow tools for the current request. You can also select a mode directly.

| Mode | When to use it |
| --- | --- |
| **Auto** | Work through questions and implementation requests in one conversation. |
| **Discuss (read only)** | Ask what the data mean, what a component does, or what a change would do while keeping the files read-only. |
| **Workflow assistant** | Ask it to create or edit a workflow or carry out workflow tasks. |
| **Draft workflow first** | Start a new workflow using the prepared-draft workflow profile. |
| **Legacy assistant** | Use the earlier assistant profile. |

Start with a question such as:

> Why are there more sequencing runs than samples in accessions.csv? Can you explain which samples have more than one run?

Then discuss how to organize the report. Ask for clarification if there is any uncertainty about the sample and run identifiers.

[![Discussion about the table and sample grouping](screenshots/current/02-discussion-table.png)](screenshots/current/02-discussion-table.png)

## 4. Ask Studio to build the workflow

Continue in the same project and conversation. For example:

> Create a Nextflow workflow using accessions.csv. Produce a report with one row per sample, its run count and all associated run IDs.

You can watch the assistant's activity and the files saved in the project. Open **Agent activity** to inspect model, tool and execution events. Open **Code** to read the current source and **Changes** to see edits. **Workflow** displays the connections extracted from the saved Nextflow source. During a coding turn, the assistant can check the saved revision and use an actionable finding to attempt a repair.

[![Saved workflow and chat](screenshots/current/13-build-request-code.png)](screenshots/current/13-build-request-code.png)

To ask for a new output, continue the conversation:

> Keep the complete report and add a separate report for samples with at least two associated runs.

The archived workflow has a full-report branch and a review-list branch. A draft can be saved even if the assistant stops before completing its turn. Inspect the saved code and check results to see what is available.

## 5. Inspect the workflow

Open **Workflow** and use **Overview** for the analysis summary or **Diagram** for the connected steps. Select a step to examine its inputs, outputs, operation and settings. Expand a subworkflow to see its internal operations. Select a connection to find the producer, consumer and source declaration.

In the accession example, follow the path from the CSV file to `SAMPLE_SUMMARY`. The workflow reads the CSV, constructs sample–run records, groups on the sample identifier, adds the run count and branches through a filter into the review report.

[![The expanded sample summary and both report branches](screenshots/current/04-expanded-workflow.png)](screenshots/current/04-expanded-workflow.png)

On a wide display, builds with **Split** can show chat, code and the workflow side by side. Drag the pane dividers to change their widths. Select a step to locate its source, or place the cursor on a saved source expression such as `groupTuple` and use **Locate** to highlight the corresponding step. Save code edits before locating a step or verifying the workflow.

[![Locating the grouping operation from the saved code](screenshots/current/14-code-to-diagram.png)](screenshots/current/14-code-to-diagram.png)

Select the grouping operator to see the key used to group the rows. **Open source** or **Open source definition**, when offered, takes you to the corresponding code.

[![The grouping operation and its source declaration](screenshots/current/05-grouping-operator.png)](screenshots/current/05-grouping-operator.png)

Click an arrow to inspect the data connection.

[![The connection between the records and the grouping operation](screenshots/current/07-connection.png)](screenshots/current/07-connection.png)

Use **Evidence** and the sample or filename search when recorded output observations are available. For example, search for `SRS308873`. Its two run identifiers are `SRR479060` and `SRR479061`. Both appear in the complete records and in the review records at the original threshold of two. The reopened view labels these earlier observations.

[![The selected sample and the recorded values in the expanded filter](screenshots/current/15-expanded-sample-evidence.png)](screenshots/current/15-expanded-sample-evidence.png)

Recorded values depend on the inputs, settings and revision that were checked. The diagram can still show the saved program when execution evidence is missing. Use the source and check findings to distinguish a connection in the code from data actually observed during a run.

## 6. Edit the workflow visually

The original review filter keeps samples with at least two associated runs. You can ask what would happen if the minimum were one before changing anything.

> What would happen if I changed the minimum number of runs from two to one? Would the complete report change?

Use **Discuss (read only)** if you want to make the read-only restriction explicit.

To apply the change yourself:

1. Open **Workflow** and select **Edit draft**.
2. Open **Inputs** and find the `min_run_count` setting. Change its value from `2` to `1`.
3. Review the proposed change. Compare **Saved source** and **Proposed source** in **Review draft**.
4. Use **Check draft** to check the proposed workflow in a temporary project copy.
5. Apply the draft when the interface allows it.
6. Open **Code** to see the changed parameter. Check the saved workflow again before relying on its results.

[![Changing a setting and reviewing the proposed source](screenshots/current/11-review-draft.png)](screenshots/current/11-review-draft.png)

The screenshot below shows the saved source after applying the edit in the reopened project.

[![The applied source change](screenshots/current/17-applied-source.png)](screenshots/current/17-applied-source.png)

Some operations and expressions cannot be edited safely through the diagram. Use the code editor or ask the assistant to make those changes. After saving a direct code edit, reopen the workflow view to inspect its updated structure.

## 7. Run and verify

Select the workflow entry file in **Workflow**, then open **Checks**. In the runtime settings, choose the Nextflow version and workflow compatibility appropriate to your project. For the accession example, select **26.04.6 · workflow study** and **Legacy DSL2 libraries**.

| Action | What happens |
| --- | --- |
| **Syntax** | Parses and analyses the source. |
| **Preview** | Constructs a workflow graph through Nextflow. |
| **Stub run** | Runs using source-owned Nextflow test stubs. |
| **Run workflow** | Executes the saved workflow with its project inputs and shows execution status and logs. |
| **Verify current workflow** | Checks the saved workflow. A fresh verification uses a temporary copy and can observe named outputs for supported requirements. |
| **Check draft** | Checks a proposed visual edit before it becomes the saved source. |

Use **Project tools** when the actual workflow dependencies are available. **Source stubs** substitute selected tool behavior for checking and should be interpreted accordingly. A workflow can execute successfully while its delivered records are incorrect. Open **Execution output** for the saved logs. Use **Run again** in the verification section to request a fresh check. Read the output findings as well as native execution status. Requirements for which there is insufficient evidence remain unverified.

[![Execution and output verification in the Checks view](screenshots/current/22-verify-controls.png)](screenshots/current/22-verify-controls.png)

In this project the saved source writes `accession_summary.tsv` and `multi_run_samples.tsv` in the corresponding Nextflow task directories. The named records can be inspected through Studio when observations have been captured.

The archived session gave the following report counts. In the reopened project we also applied and undid the parameter edit and ran a fresh native verification on the restored source. Native execution passed, while complete requirement coverage remained unverified. The reopened interface marks the receipt as stale because dependency coverage could not be established. The complete sample–run associations were independently compared with the input table. Studio's checks retained unverified items.

| Observed result | Minimum 2 | Minimum 1 | After undo |
| --- | ---: | ---: | ---: |
| Samples in complete report | 23 | 23 | 23 |
| Runs in complete report | 27 | 27 | 27 |
| Samples in review list | 4 | 23 | 4 |
| Runs in review list | 8 | 27 | 8 |
| Two-run sample SRS308873 | Included | Included | Included |
| Single-run sample SRS308865 | Excluded | Included | Excluded |

Original session:

[![A single-run sample enters the review list after lowering the threshold](screenshots/session/09-one-run.jpg)](screenshots/session/09-one-run.jpg)

The manual verification action reports findings in Checks. If you ask for a repair during chat, the workflow assistant can edit the source and recheck it.

[![Latest verification result with the limits of the recorded execution](screenshots/current/21-fresh-verification.png)](screenshots/current/21-fresh-verification.png)

## 8. Undo and inspect again

Use **Undo** in the visual editor to restore the previous source when the saved revision still permits that undo. Verify the restored project and reopen the sample evidence. The review list returns to four samples, while the complete report retains 23 samples and all 27 runs.

[![The restored filter and sample evidence](screenshots/current/20-undo.png)](screenshots/current/20-undo.png)

## 9. Working with other Nextflow projects

The same workspace can open a lab workflow or a project from another repository. Set the project inputs and runtime dependencies before running it. The optional IZS library supplies reusable source for component inspection and reuse.

| I want to… | Where to go |
| --- | --- |
| Ask about a module or analysis | Discuss |
| Create or change workflow source | Auto or Workflow assistant |
| Follow data across a branch | Workflow, then select an arrow or expand a component |
| Look up a setting or its exact source | Inspect or Inputs, then open source |
| Change a supported setting | Edit draft, review, check, apply |
| Inspect a sample's observed output | Evidence, then search for the identifier |
| Read execution logs or verify a revision | Checks |
| See file changes | Changes or Code |
| Save the project files outside Studio | Export project |

For a different model or deployment, see the [README](../README.md) and [model setup](qwen4.md). The [complete screenshot archive](screenshots/README.md) includes the original session and later reopened views of the same project.
