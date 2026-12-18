params.input = "accessions.csv"
params.min_run_count = 2

workflow SAMPLE_SUMMARY {
    take:
        accessions
    main:
        rows = accessions.splitCsv(header: true)
            .map { row -> [row.sample, row.run] }
        records = rows.groupTuple(by: 0)
            .map { entry -> [entry[0], entry[1].size(), entry[1]] }
        review = records.filter { it -> it[1] >= params.min_run_count }
    emit:
        records = records
        review = review
}

process WRITE_FULL_REPORT {
    input:
    path records_tsv
    output:
    path "accession_summary.tsv", emit: report
    script:
    """
    printf 'sample\trun_count\trun_ids\n' > accession_summary.tsv
    cat '${records_tsv}' >> accession_summary.tsv
    """
}

process WRITE_REVIEW_REPORT {
    input:
    path records_tsv
    output:
    path "multi_run_samples.tsv", emit: report
    script:
    """
    printf 'sample\trun_count\trun_ids\n' > multi_run_samples.tsv
    cat '${records_tsv}' >> multi_run_samples.tsv
    """
}

workflow {
    SAMPLE_SUMMARY(channel.fromPath(params.input))
    full_tsv = SAMPLE_SUMMARY.out.records
        .map { it -> "${it[0]}\t${it[1]}\t${it[2].join(',')}" }
        .collectFile(name: "full_records.tsv", newLine: true)
    review_tsv = SAMPLE_SUMMARY.out.review
        .map { it -> "${it[0]}\t${it[1]}\t${it[2].join(',')}" }
        .collectFile(name: "review_records.tsv", newLine: true)
    WRITE_FULL_REPORT(full_tsv)
    WRITE_REVIEW_REPORT(review_tsv)
}