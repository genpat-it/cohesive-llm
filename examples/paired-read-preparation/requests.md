# Requests from the recorded Studio session

The messages below are the actual scientist requests submitted in Auto mode during the [live recording](../../docs/demo/README.md). The input file names, accessions, and observed source are retained in the example.

## 1. Discuss the input pairs

> Read the local samples.csv and read_sources.json in this project. I have paired-end Illumina reads from two public Staphylococcus aureus runs. How should I prepare these reads before assembly, and why should both mates stay linked to their sample? Give a concise answer using the two actual run IDs. Please only discuss; do not edit or execute files.

## 2. Discuss QC and trimming

> Should we compare the read quality before and after trimming? Why use FastQC and fastp for these paired reads? Explain briefly, read only.

## 3. Build the preprocessing workflow

> Build a Nextflow workflow using samples.csv. For each sample run FastQC on the raw paired reads, trim with fastp, then run FastQC on the trimmed pair. Preserve each sample accession and R1/R2 pairing. Save paired trimmed FASTQ, raw and trimmed FastQC HTML and ZIP, and fastp JSON and HTML in separate sample-specific output directories. Use a reusable named subworkflow, with named outputs trimmed_pairs, raw_qc, trimmed_qc and fastp_reports carrying the sample accession and actual files. Make trimmed_pairs one record per sample with R1 then R2. Run the real locally installed fastp and FastQC, without containers or stubs. Use at most two threads, paired adapter detection and disable fastp duplication estimation to limit memory. Verify the saved workflow using the supplied reads.

## 4. Add a selected-sample review

> Keep all current sample processing, raw and trimmed quality reports, fastp reports and trimmed pairs exactly as they are. Add a separate review output from the trimmed FastQC records for just one selected sample, keeping the sample accession and actual report files. Add a scalar default in main.nf named params.review_sample with value ERR044595 so I can switch it in Studio. Expose that result as a named output review_qc, while continuing to process both samples. Verify the updated saved workflow using real tools.

## 5. Discuss the proposed parameter change

> If I change review_sample to ERR064912 using the saved code, what changes in the review output, and do both samples still pass through FastQC and fastp? Explain the current source only. Do not edit or execute files.

## 6. Correct the publication paths and verify

> I checked the actual outputs from the saved workflow independently. The FASTP publishDir rules copied both the FASTQ files and the fastp JSON/HTML reports into both directories. Please fix only those publication rules: trimmed should contain only the paired FASTQ files; fastp should contain only the fastp JSON and HTML reports. Preserve all processing, both sample IDs, the existing FastQC publication and the review_sample value ERR044595. The workflow should emit trimmed_pairs with at least 2 records. Emit review_qc with at least 1 record. Run real verification and capture the actual named output records so I can inspect them in Studio.
