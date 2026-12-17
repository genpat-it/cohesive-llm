import groovy.json.JsonOutput
import org.codehaus.groovy.control.MultipleCompilationErrorsException
import org.codehaus.groovy.control.SourceUnit
import org.codehaus.groovy.control.messages.SyntaxErrorMessage

// Each line contains the exact source bytes of a helper, encoded as base64.
// The parser builds an AST. It never loads or runs the supplied source.
def results = System.in.newReader('UTF-8').readLines().collect { line ->
    String source = new String(line.decodeBase64(), 'UTF-8')
    def unit = SourceUnit.create('legacy-helper.nf', source)
    try {
        unit.parse()
        unit.completePhase()
        unit.nextPhase()
        unit.convert()
    } catch (MultipleCompilationErrorsException ignored) {
        // The collector holds the original syntax location below.
    }

    def collector = unit.errorCollector
    if (!collector.hasErrors()) return [status: 'PARSED']
    def syntax = collector.errors.find { it instanceof SyntaxErrorMessage }?.cause
    if (!syntax) return [status: 'UNAVAILABLE']
    return [status: 'ERROR', line: syntax.line, column: syntax.startColumn,
            message: syntax.originalMessage.replaceAll(/\s+/, ' ').take(180)]
}
println JsonOutput.toJson(results)
