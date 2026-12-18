# Accession summary example

The CSV contains 27 publicly available sequencing-run associations for 23 sample accessions from [GSE37211](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE37211). The saved Nextflow DSL2 workflow groups the rows by sample ID, counts the runs and writes two TSV reports in the Nextflow task directories. The second report contains samples with at least two runs by default.

Import the files into Studio as a ZIP from the repository root.

```sh
zip -j accessions-workflow.zip examples/accession-summary/main.nf examples/accession-summary/accessions.csv
```

Open the project and run the workflow. From the example directory it can also be executed directly with Nextflow.

```sh
nextflow run main.nf
```

The example was demonstrated with Nextflow 26.04.6 and the legacy parser (v1). See the [usage guide](../../docs/USAGE.md) for the visual edit and verification walkthrough. Changing `min_run_count` from two to one includes all 23 samples in the review list. In both cases the full report contains all 27 run associations.

The data are accession metadata only. The workflow demonstrates metadata organization without downloading reads or carrying out a biological analysis.
