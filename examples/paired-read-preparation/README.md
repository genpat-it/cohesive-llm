# Paired-end sequencing read preparation

This example uses paired Illumina reads from two public *Staphylococcus aureus* sequencing runs, [ERR044595](https://www.ebi.ac.uk/ena/browser/view/ERR044595) and [ERR064912](https://www.ebi.ac.uk/ena/browser/view/ERR064912). The input files are small matched subsets of the [nf-core/bacass test data](https://github.com/nf-core/test-datasets/tree/32853ba6db10b45dce00b3986b9be39f9aaab038), with 10,000 read pairs per run. See [read_sources.json](read_sources.json) for the source revision, original run/sample/study identifiers, input selection and checksums.

The workflow was created during the [live Studio walkthrough](../../docs/demo/README.md). It runs FastQC on raw and trimmed reads, uses fastp to prepare paired reads, and exposes the selected sample's trimmed QC reports in a named review channel. Both samples remain in the processing path regardless of which one is selected for review.

## Open in Studio

Import the paired-read files and sample table into an empty project to reproduce the conversation.

```sh
cd examples/paired-read-preparation
zip -r paired-reads-input.zip samples.csv read_sources.json reads
```

To import the final saved workflow with its inputs, use the following command.

```sh
zip -r paired-reads-workflow.zip main.nf samples.csv read_sources.json reads
```

Choose **Project tools** and use Nextflow 26.04.6 with **Legacy DSL2 libraries** in Checks. The recorded native executions used fastp 0.23.1 and FastQC 0.12.1 available on the worker's executable path. The workflow can also be started in this directory using Nextflow with those tools available.

```sh
nextflow run main.nf
```

Set `review_sample` to `ERR064912` in the diagram's Inputs editor to view the second sample's review records. Review the proposed source, apply it, verify the saved workflow and undo the change.

The two report types and trimmed reads are published under each accession in `results/`. The `review_qc` output is a named workflow record stream. The complete raw and trimmed FastQC reports are still produced for both samples.

The [recorded result checks](observed_results.json) and [actual requests](requests.md) describe the session. The example demonstrates read preprocessing and QC on a bounded public subset. It does not carry out genome assembly or establish a biological conclusion.

The bundled reads are derived from the [nf-core test-datasets repository](https://github.com/nf-core/test-datasets), distributed with its [MIT license](READ-DATA-LICENSE). The selection preserves matched read IDs and retains their sequence and quality strings.
