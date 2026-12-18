# Live Studio walkthrough · Paired-end read preprocessing

[![Watch the real screen recording](poster.jpg)](studio-walkthrough.mp4?raw=true)

[Open or download the video](studio-walkthrough.mp4?raw=true) (3 min 28 s, 1920 × 1080).

This is a recording of a new local Studio project using the Qwen4 endpoint, with the original chat turns, actual source edits, native execution, diagram interactions and report views. Waiting periods are accelerated or cut. The conversation remains in the same project when the browser is reopened. The walkthrough uses two public *Staphylococcus aureus* paired-read subsets and the real fastp and FastQC executables.

| Time | What happens |
| --- | --- |
| 0:00 | Create a project and import the two read pairs |
| 0:09 | Ask about sample identity and paired reads |
| 0:28 | Discuss FastQC and trimming |
| 0:40 | Request a workflow, see the first draft and return to the repaired revision |
| 1:11 | Ask the assistant to add a selected-sample review |
| 1:30 | Discuss the effect of changing the selected sample |
| 1:46 | Review and apply the visual edit |
| 2:04 | Verify the saved workflow and undo |
| 2:16 | Correct duplicated publication paths |
| 2:38 | Expand the workflow and inspect source and connections |
| 2:47 | Run the actual workflow and capture named outputs |
| 3:08 | Inspect the observed sample through the full diagram |
| 3:18 | Open the actual fastp and FastQC reports |

The first automatic checks failed before the assistant corrected the workflow. The native execution subsequently passed, and the final corrected source produced the expected paired files and reports. The independent checks established the retained read counts, sample pairing and publication. Studio's verification still reports incomplete coverage of scientific requirements.

Use the [step-by-step guide](../USAGE.md), [example files and public input provenance](../../examples/paired-read-preparation/README.md), [actual requests](../../examples/paired-read-preparation/requests.md) and [observed file checks](../../examples/paired-read-preparation/observed_results.json) to reproduce the workflow. The [full screenshot gallery](../screenshots/README.md) includes higher-resolution captures, including the latest local Split interface.
