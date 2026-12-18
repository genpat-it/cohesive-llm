/*
 * main.nf — Paired-end Illumina read preparation for Staphylococcus aureus assembly.
 *
 * For each sample in samples.csv (run ERR044595 and ERR064912):
 *   1. FastQC on the raw R1/R2 pair
 *   2. fastp trimming with paired adapter detection (mates stay linked, R1 then R2)
 *   3. FastQC on the trimmed pair
 *
 * Outputs are saved in per-sample directories under results/:
 *   results/<sample>/trimmed/  trimmed R1 + R2 FASTQ
 *   results/<sample>/fastqc/   raw and trimmed FastQC HTML + ZIP
 *   results/<sample>/fastp/    fastp JSON + HTML reports
 *
 * Real locally installed fastp and FastQC are executed; no containers, no stubs.
 * Threads are capped at 2 and fastp duplication estimation is disabled to limit memory.
 */

params.samples_csv = "${projectDir}/samples.csv"
params.outdir = "${projectDir}/results"
params.save_output = true
// Scalar default for Studio: pick which sample's trimmed FastQC records are exposed as review_qc.
params.review_sample = "ERR044595"

process FASTP {
    tag "$id"
    cpus 2
    memory '2.GB'
    publishDir "${params.outdir}/${id}/trimmed", mode: 'copy', enabled: params.save_output, pattern: '*.fastq.gz'
    publishDir "${params.outdir}/${id}/fastp", mode: 'copy', enabled: params.save_output, pattern: '*_fastp.json'
    publishDir "${params.outdir}/${id}/fastp", mode: 'copy', enabled: params.save_output, pattern: '*_fastp.html'

    input:
    tuple val(id), path(read1), path(read2)

    output:
    tuple val(id), path("${id}_trim_R1.fastq.gz"), path("${id}_trim_R2.fastq.gz"), emit: trim_fastq
    tuple val(id), path("${id}_fastp.json"), path("${id}_fastp.html"), emit: reports

    script:
    """
    fastp \\
        -i $read1 \\
        -I $read2 \\
        -o ${id}_trim_R1.fastq.gz \\
        -O ${id}_trim_R2.fastq.gz \\
        --detect_adapter_for_pe \\
        --dont_eval_duplication \\
        -w 2 \\
        --json ${id}_fastp.json \\
        --html ${id}_fastp.html
    """
}

process RAW_FASTQC {
    tag "$id"
    cpus 2
    publishDir "${params.outdir}/${id}/fastqc", mode: 'copy', enabled: params.save_output

    input:
    tuple val(id), path(reads)

    output:
    tuple val(id), path("*_fastqc.html"), path("*_fastqc.zip"), emit: reports

    script:
    """
    fastqc -t 2 -f fastq -o . $reads
    """
}

process TRIMMED_FASTQC {
    tag "$id"
    cpus 2
    publishDir "${params.outdir}/${id}/fastqc", mode: 'copy', enabled: params.save_output

    input:
    tuple val(id), path(reads)

    output:
    tuple val(id), path("*_fastqc.html"), path("*_fastqc.zip"), emit: reports

    script:
    """
    fastqc -t 2 -f fastq -o . $reads
    """
}

// Reusable named subworkflow: raw FastQC -> fastp trim -> trimmed FastQC.
// One record per sample flows through, so R1/R2 stay linked to the sample accession.
workflow SAMPLE_QC {
    take:
    samples // [sample_id, read1, read2], one record per sample

    main:
    FASTP(samples)
    RAW_FASTQC(samples.map { id, r1, r2 -> [id, [r1, r2]] })
    TRIMMED_FASTQC(FASTP.out.trim_fastq.map { id, t1, t2 -> [id, [t1, t2]] })

    emit:
    trimmed_pairs = FASTP.out.trim_fastq   // tuple(sample, R1, R2), R1 then R2
    raw_qc        = RAW_FASTQC.out.reports // tuple(sample, html, zip)
    // (raw and trimmed FastQC are separate processes so each call's outputs are named)
    trimmed_qc    = TRIMMED_FASTQC.out.reports
    fastp_reports = FASTP.out.reports      // tuple(sample, json, html)
    // Separate review output: trimmed FastQC records for the selected sample only.
    // Both samples are still fully processed; only this named output is filtered.
    review_qc = TRIMMED_FASTQC.out.reports.filter { id, html, zip -> id == params.review_sample }
}

workflow {
    // samples.csv carries the sample accession and its paired read paths.
    samples = Channel
        .fromPath(params.samples_csv)
        .splitCsv(header: true, sep: ',')
        .map { row -> [row.sample, file(row.r1), file(row.r2)] }

    SAMPLE_QC(samples)
}
