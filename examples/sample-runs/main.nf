params.samples = "${projectDir}/samples.csv"
params.minimum = 2

workflow GROUP_RUNS {
    take:
    sheet
    main:
    groups = sheet
        .splitCsv(header: true)
        .map { row -> tuple(row.sample, row.run) }
        .groupTuple()
    emit:
    samples = groups
}

workflow {
    GROUP_RUNS(Channel.fromPath(params.samples, checkIfExists: true))
    all = GROUP_RUNS.out.samples
    review = all.filter { sample, runs -> runs.size() >= params.minimum }

    all.view { sample, runs -> "Sample report: ${sample} ${runs.sort(false).join(',')}" }
    review.view { sample, runs -> "Review list: ${sample} ${runs.sort(false).join(',')}" }
}
